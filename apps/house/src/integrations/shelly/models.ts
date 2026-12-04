// Model identification, MAC normalization, plug vs relay distinction, and sleep-interval defaults
// across Shelly Gen1 and Gen2/Gen3/Gen4 hardware.
import type { ShellyDeviceInfo, ShellyGeneration } from './types.js';

const MAC_HEX_RE = /^[0-9A-F]{12}$/;

/** Normalizes any MAC format (`aa:bb:cc:dd:ee:ff`, `AA-BB-...`, `aabbccddeeff`) to 12 uppercase hex chars. */
export function normalizeMac(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[^0-9a-fA-F]/g, '').toUpperCase();
  return MAC_HEX_RE.test(cleaned) ? cleaned : null;
}

/** Short 4-character suffix of a normalized MAC used in fallback device names. */
export function shortMac(mac: string): string {
  return mac.slice(-4);
}

/** True when an mDNS `_http._tcp` service name or host looks like a Gen1 Shelly device. */
export function isShellyMdnsName(name: string, host?: string): boolean {
  const n = name.trim().toLowerCase();
  const h = (host ?? '').trim().toLowerCase();
  return n.startsWith('shelly') || h.startsWith('shelly');
}

/** Extracts a 12-hex MAC suffix from a Shelly mDNS instance name like `shellyplus1pm-aabbccddeeff`. */
export function macFromMdnsName(name: string): string | null {
  const m = /([0-9a-fA-F]{12})$/.exec(name.trim());
  return m ? normalizeMac(m[1]) : null;
}

/**
 * True when the Shelly hardware is a smart plug (whose switch is an `outlet` by default).
 * Relays (Shelly 1, 1PM, 2.5, Plus 1/2PM, Pro 1/2/4PM, Gen3/Gen4 relays) return false so they stay plain
 * switches for the server's door and everyday classifier.
 */
export function isPlugModel(model: string, app?: string | null): boolean {
  const m = model.toUpperCase();
  if (m.startsWith('SHPLG') || m.startsWith('SNPL-') || m.startsWith('S3PL-') || m.startsWith('S4PL-')) {
    return true;
  }
  const a = (app ?? '').toLowerCase();
  return a.includes('plug');
}

/** Gen1 models whose `/status.tmp` and CoIoT 3101 report ambient room temperature (not PCB temperature). */
const GEN1_AMBIENT_TEMP_PREFIXES = ['SHHT-', 'SHWT-', 'SHSM-', 'SHDW-'];

/** True when a Gen1 model's `/status.tmp` is an ambient room temperature sensor rather than internal PCB heat. */
export function isGen1AmbientTempModel(model: string): boolean {
  const m = model.toUpperCase();
  return GEN1_AMBIENT_TEMP_PREFIXES.some((p) => m.startsWith(p));
}

/** Gen1 models that operate on battery and enter deep sleep between reports. */
const GEN1_SLEEPY_PREFIXES = ['SHHT-', 'SHWT-', 'SHDW-', 'SHSM-', 'SHBTN-', 'SHMOS-', 'SHSEN-'];

/** Gen2/Gen3/Gen4 models and app names known to be battery-powered sleeping devices. */
const GEN2_SLEEPY_MODELS = new Set([
  'SNSN-0013A', // Shelly Plus H&T
  'S3SN-0U12A', // Shelly H&T Gen3
  'SNSN-0031Z', // Shelly Plus Smoke
  'S4SN-0071A', // Shelly Flood Gen4
]);

const GEN2_SLEEPY_APPS = new Set(['plusht', 'htg3', 'htg4', 'plussmoke', 'smokeg3', 'floodg4', 'plusflood']);

/** True when a Shelly model is known to be battery-powered and sleep between wakeups. */
export function isKnownSleepyModel(model: string, app?: string | null): boolean {
  const m = model.toUpperCase();
  if (GEN1_SLEEPY_PREFIXES.some((p) => m.startsWith(p))) return true;
  if (GEN2_SLEEPY_MODELS.has(m)) return true;
  const a = (app ?? '').toLowerCase();
  if (GEN2_SLEEPY_APPS.has(a)) return true;
  return false;
}

/** Default wake interval (seconds) when a battery device does not report its own period yet. */
export function defaultWakeIntervalSec(model: string, app?: string | null): number {
  const m = model.toUpperCase();
  const a = (app ?? '').toLowerCase();
  if (m.startsWith('SHSM-') || a.includes('smoke') || m === 'SNSN-0031Z') return 24 * 3600;
  if (m.startsWith('SHDW-') || m.startsWith('SHBTN-')) return 24 * 3600;
  if (m.startsWith('SHHT-') || m.startsWith('SHWT-') || a.includes('ht') || a.includes('flood')) {
    return 12 * 3600;
  }
  return 12 * 3600;
}

/** Default wake interval (seconds) for Shelly BLU sensors bridged over a Gen2+/3/4 gateway. */
export const DEFAULT_BLU_WAKE_INTERVAL_SEC = 24 * 3600;

/**
 * Grace multiplier applied to a sleeping battery device's wake interval before marking it unavailable
 * (matches Home Assistant's 2.2× margin for missed wakeups and clock drift).
 */
export const SLEEP_EXPIRY_MARGIN = 2.2;

/** Known model codes mapped to readable fallback names when the device has no user-configured name. */
const MODEL_NAMES: Readonly<Record<string, string>> = {
  'SHSW-1': 'Shelly 1',
  'SHSW-L': 'Shelly 1L',
  'SHSW-PM': 'Shelly 1PM',
  'SHSW-21': 'Shelly 2',
  'SHSW-25': 'Shelly 2.5',
  'SHSW-44': 'Shelly 4Pro',
  'SHPLG-1': 'Shelly Plug',
  'SHPLG-S': 'Shelly Plug S',
  'SHPLG-U1': 'Shelly Plug US',
  'SHPLG2-1': 'Shelly Plug',
  'SHDM-1': 'Shelly Dimmer',
  'SHDM-2': 'Shelly Dimmer 2',
  SHRGBW2: 'Shelly RGBW2',
  'SHBLB-1': 'Shelly Bulb',
  'SHCB-1': 'Shelly Bulb RGBW',
  'SHBDUO-1': 'Shelly Duo',
  'SHVIN-1': 'Shelly Vintage',
  SHEM: 'Shelly EM',
  'SHEM-3': 'Shelly 3EM',
  'SHHT-1': 'Shelly H&T',
  'SHWT-1': 'Shelly Flood',
  'SHSM-01': 'Shelly Smoke',
  'SHDW-1': 'Shelly Door/Window',
  'SHDW-2': 'Shelly Door/Window 2',
  'SHBTN-1': 'Shelly Button1',
  'SHBTN-2': 'Shelly Button1',
  'SHIX3-1': 'Shelly i3',
  'SHMOS-01': 'Shelly Motion',
  'SHMOS-02': 'Shelly Motion 2',
  'SNSW-001X16EU': 'Shelly Plus 1',
  'SNSW-001P16EU': 'Shelly Plus 1PM',
  'SNSW-002P16EU': 'Shelly Plus 2PM',
  'SNPL-00112EU': 'Shelly Plus Plug S',
  'SNPL-00116US': 'Shelly Plus Plug US',
  'SNPL-00112UK': 'Shelly Plus Plug UK',
  'S3PL-00112EU': 'Shelly Plug S Gen3',
  'SNSN-0013A': 'Shelly Plus H&T',
  'S3SN-0U12A': 'Shelly H&T Gen3',
  'SNSN-0031Z': 'Shelly Plus Smoke',
  'S4SN-0071A': 'Shelly Flood Gen4',
  'SNSN-0024X': 'Shelly Plus i4',
  'S3SN-0024X': 'Shelly i4 Gen3',
  'SPEM-003CEBEU': 'Shelly Pro 3EM',
  'SPEM-002CEBEU50': 'Shelly Pro EM-50',
  'SPSW-004PE16EU': 'Shelly Pro 4PM',
  'SNDM-0013US': 'Shelly Plus Wall Dimmer',
  'SNDC-0D4P10WW': 'Shelly Plus RGBW PM',
  'S3DM-0A101WWL': 'Shelly Dimmer 0/1-10V PM Gen3',
};

/** Readable display label for a Shelly model code or Gen2+ `app` string. */
export function friendlyModelName(model: string, app?: string | null): string {
  const known = MODEL_NAMES[model.toUpperCase()];
  if (known) return known;
  const clean = app?.trim();
  if (clean) {
    return clean.toLowerCase().startsWith('shelly') ? clean : `Shelly ${clean}`;
  }
  return `Shelly ${model}`;
}

/** Fallback device name combining model and short MAC when the owner didn't name the device on Shelly. */
export function defaultDeviceName(model: string, mac: string, app?: string | null): string {
  return `${friendlyModelName(model, app)} (${shortMac(mac)})`;
}

/** Parses `GET /shelly` response JSON for both Gen1 and Gen2/Gen3/Gen4 devices. */
export function parseShellyInfo(raw: unknown): ShellyDeviceInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const mac = normalizeMac(obj.mac);
  if (!mac) return null;

  // Gen2, Gen3, and Gen4 include numeric `gen` (2, 3, or 4) and `model` / `id`.
  if (typeof obj.gen === 'number') {
    if (obj.gen !== 1 && obj.gen !== 2 && obj.gen !== 3 && obj.gen !== 4) return null;
    const generation = obj.gen as ShellyGeneration;
    if (generation === 1) {
      return parseGen1Info(obj, mac);
    }
    const model = typeof obj.model === 'string' && obj.model.trim() ? obj.model.trim() : null;
    const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : null;
    if (!model && !id) return null;
    const app = typeof obj.app === 'string' && obj.app.trim() ? obj.app.trim() : null;
    const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : null;
    const authDomain =
      typeof obj.auth_domain === 'string' && obj.auth_domain.trim() ? obj.auth_domain.trim() : null;
    const profile = typeof obj.profile === 'string' && obj.profile.trim() ? obj.profile.trim() : null;
    const firmware =
      typeof obj.ver === 'string' && obj.ver.trim()
        ? obj.ver.trim()
        : typeof obj.fw_id === 'string' && obj.fw_id.trim()
          ? obj.fw_id.trim()
          : null;
    const resolvedModel = model ?? app ?? 'Shelly';
    return {
      generation,
      mac,
      deviceId: id ?? `shelly-${mac.toLowerCase()}`,
      model: resolvedModel,
      app,
      name,
      authEnabled: Boolean(obj.auth_en),
      authDomain,
      profile,
      firmware,
      sleepMode: isKnownSleepyModel(resolvedModel, app),
    };
  }

  // Gen1 has `type` (e.g. "SHSW-1") and no `gen` field.
  return parseGen1Info(obj, mac);
}

function parseGen1Info(obj: Record<string, unknown>, mac: string): ShellyDeviceInfo | null {
  const type = typeof obj.type === 'string' && obj.type.trim() ? obj.type.trim() : null;
  if (!type) return null;
  const fw = typeof obj.fw === 'string' && obj.fw.trim() ? obj.fw.trim() : null;
  const sleepFlag = obj.sleep_mode === true || isKnownSleepyModel(type, null);
  return {
    generation: 1,
    mac,
    deviceId: `${type}-${mac}`,
    model: type,
    app: null,
    name: null,
    authEnabled: Boolean(obj.auth),
    authDomain: null,
    profile: null,
    firmware: fw,
    sleepMode: sleepFlag,
  };
}

/** Parses a Gen1 `settings.sleep_mode` object (`{ period, unit }`) into seconds. */
export function parseGen1SleepPeriodSec(sleepMode: unknown): number | null {
  if (!sleepMode || typeof sleepMode !== 'object') return null;
  const rec = sleepMode as Record<string, unknown>;
  const period = typeof rec.period === 'number' && Number.isFinite(rec.period) ? rec.period : null;
  if (period === null || period <= 0) return null;
  const unit = typeof rec.unit === 'string' ? rec.unit.toLowerCase() : 'm';
  if (unit === 's') return Math.round(period);
  if (unit === 'h') return Math.round(period * 3600);
  return Math.round(period * 60);
}
