// Grouping ETS group addresses into logical KNX devices, mapping datapoint types to Whombat's house model,
// translating incoming bus telegrams to capability state, and planning KNX write telegrams for actions.
import type {
  HouseActionCommand,
  HouseActionErrorCode,
  HouseCapabilityMeta,
  HouseCapabilityState,
  HouseCoverState,
  HouseRgb,
} from '@whombat/core';
import { z } from 'zod';
import type { NativeCapability, NativeDevice } from '../integration.js';
import { decodeDpt, dptMainType, encodeDpt, isSupportedDpt, normalizeDpt } from './dpt.js';
import type { EtsFunction, EtsGroupAddress, EtsProject } from './ets.js';
import { ApciType, type KnxCemiTelegram } from './protocol.js';

// ---------------------------------------------------------------------------------------------------------------
// Sealed configuration schemas for mapped KNX devices and capabilities
// ---------------------------------------------------------------------------------------------------------------

export const KnxAddressRefSchema = z.object({
  ga: z.string().min(3).max(16),
  dpt: z.string().min(1).max(16),
});
export type KnxAddressRef = z.infer<typeof KnxAddressRefSchema>;

export const KnxCapabilityAddressesSchema = z.object({
  switchGa: KnxAddressRefSchema.optional(),
  switchStatusGa: KnxAddressRefSchema.optional(),
  brightnessGa: KnxAddressRefSchema.optional(),
  brightnessStatusGa: KnxAddressRefSchema.optional(),
  dimmingGa: KnxAddressRefSchema.optional(),
  colorTempGa: KnxAddressRefSchema.optional(),
  colorTempStatusGa: KnxAddressRefSchema.optional(),
  rgbGa: KnxAddressRefSchema.optional(),
  rgbStatusGa: KnxAddressRefSchema.optional(),
  moveGa: KnxAddressRefSchema.optional(),
  stopGa: KnxAddressRefSchema.optional(),
  positionGa: KnxAddressRefSchema.optional(),
  positionStatusGa: KnxAddressRefSchema.optional(),
  tiltGa: KnxAddressRefSchema.optional(),
  tiltStatusGa: KnxAddressRefSchema.optional(),
  temperatureGa: KnxAddressRefSchema.optional(),
  setpointGa: KnxAddressRefSchema.optional(),
  setpointStatusGa: KnxAddressRefSchema.optional(),
  modeGa: KnxAddressRefSchema.optional(),
  modeStatusGa: KnxAddressRefSchema.optional(),
  valueGa: KnxAddressRefSchema.optional(),
  sceneNumber: z.number().int().min(0).max(63).optional(),
});
export type KnxCapabilityAddresses = z.infer<typeof KnxCapabilityAddressesSchema>;

export const KnxCapabilityConfigSchema = z.object({
  key: z.string().min(1).max(120),
  kind: z.enum([
    'light',
    'switch',
    'fan',
    'cover',
    'climate',
    'lock',
    'alarm',
    'valve',
    'sensor',
    'binary',
    'camera',
    'media',
    'energy',
    'button',
    'scene',
  ]),
  name: z.string().min(1).max(120),
  readOnly: z.boolean(),
  deviceClass: z.string().max(64).nullable(),
  unit: z.string().max(32).nullable(),
  matter: z.boolean(),
  isContact: z.boolean().optional(),
  min: z.number().nullable().optional(),
  max: z.number().nullable().optional(),
  step: z.number().positive().nullable().optional(),
  hvacModes: z.array(z.string().max(40)).optional(),
  addresses: KnxCapabilityAddressesSchema,
});
export type KnxCapabilityConfig = z.infer<typeof KnxCapabilityConfigSchema>;

export const KnxDeviceConfigSchema = z.object({
  key: z.string().min(1).max(160),
  name: z.string().min(1).max(120),
  suggestedRoom: z.string().max(80).nullable(),
  capabilities: z.array(KnxCapabilityConfigSchema).min(1),
});
export type KnxDeviceConfig = z.infer<typeof KnxDeviceConfigSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Name & role heuristics (EN, NL, DE ETS conventions)
// ---------------------------------------------------------------------------------------------------------------

interface GaWithRole {
  ga: EtsGroupAddress;
  dpt: string;
  role: string | null;
  isStatus: boolean;
  baseName: string;
}

const STATUS_WORD_RE =
  /(?:^|[\s\-_:/])(status|state|feedback|fb|rückmeldung|rueckmeldung|rm|terugmelding|ist|actual|actueel|info)(?:$|[\s\-_:/])/i;

const ROLE_GROUP_RE =
  /^(?:switch|switching|schakelen|schalten|status|feedback|terugmelding|rückmeldung|rueckmeldung|dim|dimming|dimmen|brightness|helligkeit|position|positie|up[\s/_-]?down|move|stop|stop[\s/_-]?step|temperature|temperatuur|temperatur|setpoint|soll|doel|mode|modus|hvac|climate|klimaat|energy|energie|power|vermogen|sensors?|sensoren|contacts?|contacten|kontakte|tilt|slat|lamellen|rgb|color|colour|kleur|scenes?|scènes?)$/i;

const LIGHT_WORD_RE =
  /\b(light|lights|lamp|lamps|spot|spots|ceiling|pendant|chandelier|sconce|strip|led|verlichting|licht|plafondlamp|wandlamp|staanlamp|beleuchtung|leuchte|lichtband|dimmer|dimmable)\b/i;

const OUTLET_WORD_RE = /\b(outlet|socket|plug|stopcontact|wandcontactdoos|steckdose)\b/i;

const COVER_WORD_RE =
  /\b(blind|blinds|shutter|shutters|curtain|curtains|shade|shades|awning|jalousie|rolluik|rolluiken|gordijn|gordijnen|zonwering|screen|screens|rollladen|markise|vorhang)\b/i;

const DOOR_WORD_RE = /\b(door|deur|tür|tuere|gate|poort|tor|garage|garagedeur|garagentor)\b/i;
const GARAGE_WORD_RE = /\b(garage|garagedeur|garagentor)\b/i;
const GATE_WORD_RE = /\b(gate|poort|tor)\b/i;
const WINDOW_WORD_RE = /\b(window|raam|venster|fenster)\b/i;

const SETPOINT_WORD_RE = /\b(setpoint|target|soll|sollwert|doel|doeltemperatuur|gewenst|streef)\b/i;
const STOP_WORD_RE = /\b(stop|stopp|step|halt|step\/stop|stop\/step)\b/i;
const TILT_WORD_RE = /\b(tilt|slat|slats|lamel|lamellen|lamelle|kantel|kantelen|angle|hoek)\b/i;
const MOTION_WORD_RE = /\b(motion|movement|beweging|bewegung|pir|presence|aanwezig|aanwezigheid|präsenz)\b/i;
const LEAK_WORD_RE = /\b(leak|water|moisture|lek|lekkage|vocht|wasser)\b/i;
const SMOKE_WORD_RE = /\b(smoke|fire|rook|brand|rauch)\b/i;

const TRAILING_ROLE_RE = new RegExp(
  '(?:[\\s\\-_:/]+(?:' +
    [
      'brightness\\s+status',
      'position\\s+status',
      'setpoint\\s+status',
      'switch\\s+status',
      'mode\\s+status',
      'color\\s+temp(?:erature)?\\s+status',
      'colour\\s+temp(?:erature)?\\s+status',
      'rgb\\s+status',
      'tilt\\s+status',
      'slat\\s+status',
      'relative\\s+dimming',
      'rel\\.?\\s*dim(?:ming)?',
      'dim(?:ming)?\\s+value',
      'dim(?:ming)?\\s+status',
      'dim(?:ming)?\\s+control',
      'actual\\s+temp(?:erature)?',
      'current\\s+temp(?:erature)?',
      'target\\s+temp(?:erature)?',
      'setpoint\\s+temp(?:erature)?',
      'operating\\s+mode',
      'hvac\\s+mode',
      'up\\s*\\/\\s*down',
      'open\\s*\\/\\s*close',
      'on\\s*\\/\\s*off',
      'aan\\s*\\/\\s*uit',
      'ein\\s*\\/\\s*aus',
      'step\\s*\\/\\s*stop',
      'stop\\s*\\/\\s*step',
      'omhoog\\s*\\/\\s*omlaag',
      'auf\\s*\\/\\s*ab',
      'switch',
      'schakelen',
      'schakelaar',
      'schalten',
      'status',
      'state',
      'feedback',
      'fb',
      'rückmeldung',
      'rueckmeldung',
      'rm',
      'terugmelding',
      'brightness',
      'helligkeit',
      'dimming',
      'dimmen',
      'dimwaarde',
      'dim',
      'color\\s+temp(?:erature)?',
      'colour\\s+temp(?:erature)?',
      'kelvin',
      'rgb',
      'move',
      'fahren',
      'stopp?',
      'position',
      'positie',
      'height',
      'hoogte',
      'tilt',
      'slat',
      'lamellen?',
      'kantelen',
      'setpoint',
      'soll(?:wert)?',
      'doel(?:temperatuur)?',
      'actual',
      'actueel',
      'ist',
      'temperature',
      'temperatuur',
      'temperatur',
      'temp',
      'humidity',
      'vochtigheid',
      'feuchte',
      'illuminance',
      'lux',
      'power',
      'vermogen',
      'leistung',
      'energy',
      'energie',
      'mode',
      'modus',
      'betriebsart',
      'contact',
      'command',
      'cmd',
      'control',
      'value',
      'waarde',
    ].join('|') +
    '))+$',
  'i',
);

/** Strips trailing KNX role suffixes (switch, status, brightness, position, setpoint, ...) while keeping a non-empty name. */
export function extractBaseName(name: string): string {
  const trimmed = name.trim();
  const stripped = trimmed.replace(TRAILING_ROLE_RE, '').trim();
  return stripped.length >= 2 ? stripped : trimmed;
}

function normalizeKeyText(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, ' ');
}

function isStatusAddress(ga: EtsGroupAddress, role: string | null): boolean {
  if (role) {
    if (/^(?:info|status|feedback)/i.test(role) || /status|feedback/i.test(role)) return true;
  }
  if (STATUS_WORD_RE.test(ga.name)) return true;
  if (ga.groupPath.some((seg) => STATUS_WORD_RE.test(seg))) return true;
  return false;
}

function inferCoverDeviceClass(text: string): string | null {
  if (GARAGE_WORD_RE.test(text)) return 'garage';
  if (GATE_WORD_RE.test(text)) return 'gate';
  if (DOOR_WORD_RE.test(text)) return 'door';
  if (/\b(curtain|curtains|gordijn|gordijnen|vorhang)\b/i.test(text)) return 'curtain';
  if (/\b(shutter|shutters|rolluik|rolluiken|rollladen)\b/i.test(text)) return 'shutter';
  if (/\b(awning|zonwering|markise)\b/i.test(text)) return 'awning';
  if (/\b(shade|shades|screen|screens)\b/i.test(text)) return 'shade';
  if (/\b(blind|blinds|jalousie)\b/i.test(text)) return 'blind';
  if (WINDOW_WORD_RE.test(text)) return 'window';
  return null;
}

function inferBinaryDeviceClass(dpt: string, text: string): { deviceClass: string; isContact: boolean } {
  if (dpt === '1.019') {
    if (GARAGE_WORD_RE.test(text)) return { deviceClass: 'garage_door', isContact: true };
    if (DOOR_WORD_RE.test(text)) return { deviceClass: 'door', isContact: true };
    if (WINDOW_WORD_RE.test(text)) return { deviceClass: 'window', isContact: true };
    return { deviceClass: 'opening', isContact: true };
  }
  if (dpt === '1.018') return { deviceClass: 'occupancy', isContact: false };
  if (dpt === '1.005') return { deviceClass: 'problem', isContact: false };
  if (SMOKE_WORD_RE.test(text)) return { deviceClass: 'smoke', isContact: false };
  if (LEAK_WORD_RE.test(text)) return { deviceClass: 'moisture', isContact: false };
  if (MOTION_WORD_RE.test(text)) return { deviceClass: 'motion', isContact: false };
  if (GARAGE_WORD_RE.test(text)) return { deviceClass: 'garage_door', isContact: true };
  if (DOOR_WORD_RE.test(text)) return { deviceClass: 'door', isContact: true };
  if (WINDOW_WORD_RE.test(text)) return { deviceClass: 'window', isContact: true };
  return { deviceClass: 'opening', isContact: false };
}

function inferSuggestedRoom(groupPath: readonly string[]): string | null {
  for (let i = groupPath.length - 1; i >= 0; i--) {
    const seg = (groupPath[i] ?? '').trim();
    if (!seg) continue;
    if (ROLE_GROUP_RE.test(seg) || LIGHT_WORD_RE.test(seg) || COVER_WORD_RE.test(seg)) continue;
    return seg.slice(0, 80);
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// Grouping ETS project -> KnxDeviceConfig[]
// ---------------------------------------------------------------------------------------------------------------

/**
 * Groups parsed ETS group addresses into logical Whombat devices:
 * 1. Uses ETS 6 `<Function>` definitions when present in a `.knxproj`.
 * 2. Groups remaining group addresses by enclosing scope (skipping function-only middle groups such as
 *    "Status" or "Dimming" so split command/status trees still merge) plus normalized base name.
 */
export function groupEtsProject(project: EtsProject): KnxDeviceConfig[] {
  const byAddress = new Map<string, EtsGroupAddress>();
  for (const ga of project.groupAddresses) {
    if (!byAddress.has(ga.address)) byAddress.set(ga.address, ga);
  }

  const devices: KnxDeviceConfig[] = [];
  const consumedAddresses = new Set<string>();

  // Tier 1: ETS 6 Functions.
  for (const fn of project.functions) {
    const members: GaWithRole[] = [];
    for (const ref of fn.groupAddresses) {
      const ga = byAddress.get(ref.address);
      if (!ga) continue;
      const dpt = normalizeDpt(ga.dpt);
      if (!dpt || !isSupportedDpt(dpt)) continue;
      members.push({
        ga,
        dpt,
        role: ref.role,
        isStatus: isStatusAddress(ga, ref.role),
        baseName: fn.name,
      });
    }
    if (members.length === 0) continue;
    const caps = buildCapabilitiesForGroup(fn.name, members, fn);
    if (caps.length === 0) continue;
    for (const m of members) consumedAddresses.add(m.ga.address);
    devices.push({
      key: `fn:${fn.id}`,
      name: fn.name.slice(0, 120),
      suggestedRoom: fn.roomName
        ? fn.roomName.slice(0, 80)
        : inferSuggestedRoom(members[0]?.ga.groupPath ?? []),
      capabilities: caps,
    });
  }

  // Tier 2: Group structure and normalized base name for remaining group addresses.
  const buckets = new Map<string, { displayName: string; members: GaWithRole[]; room: string | null }>();
  for (const ga of project.groupAddresses) {
    if (consumedAddresses.has(ga.address)) continue;
    const dpt = normalizeDpt(ga.dpt);
    if (!dpt || !isSupportedDpt(dpt)) continue;

    const baseName = extractBaseName(ga.name);
    const scope = scopeKeyForGroupPath(ga.groupPath);
    const bucketKey = `${scope}\0${normalizeKeyText(baseName)}`;
    let bucket = buckets.get(bucketKey);
    if (!bucket) {
      bucket = {
        displayName: baseName,
        members: [],
        room: inferSuggestedRoom(ga.groupPath),
      };
      buckets.set(bucketKey, bucket);
    }
    bucket.members.push({
      ga,
      dpt,
      role: null,
      isStatus: isStatusAddress(ga, null),
      baseName,
    });
  }

  for (const bucket of buckets.values()) {
    const caps = buildCapabilitiesForGroup(bucket.displayName, bucket.members, null);
    if (caps.length === 0) continue;
    const primaryGa = bucket.members.map((m) => m.ga.address).sort()[0] as string;
    devices.push({
      key: `ga:${primaryGa}`,
      name: bucket.displayName.slice(0, 120),
      suggestedRoom: bucket.room,
      capabilities: caps,
    });
  }

  return devices;
}

function scopeKeyForGroupPath(groupPath: readonly string[]): string {
  if (groupPath.length === 0) return '';
  // When the innermost group is a role/function folder (e.g. "Lights / Status" vs "Lights / Switch"),
  // scope by its parent so command and status addresses merge into one device.
  const last = groupPath[groupPath.length - 1] ?? '';
  const effective =
    groupPath.length >= 2 && ROLE_GROUP_RE.test(last.trim()) ? groupPath.slice(0, -1) : groupPath;
  return effective.map(normalizeKeyText).join('/');
}

function buildCapabilitiesForGroup(
  deviceName: string,
  members: readonly GaWithRole[],
  etsFn: EtsFunction | null,
): KnxCapabilityConfig[] {
  const caps: KnxCapabilityConfig[] = [];
  const used = new Set<string>();
  const contextText = [
    deviceName,
    etsFn?.roomName ?? '',
    ...members.flatMap((m) => [m.ga.name, ...m.ga.groupPath]),
  ].join(' ');

  // 1. Cover: 1.008 (up/down), 1.009 (open/close), 3.008 (blinds step), ETS function FT-3/FT-9,
  //    or cover-named 5.001/5.003 position/tilt.
  const hasCoverMove = members.some(
    (m) =>
      m.dpt === '1.008' ||
      m.dpt === '1.009' ||
      m.dpt === '3.008' ||
      (m.role && /moveupdown|stopstep|shutter|blind|slat/i.test(m.role)) ||
      etsFn?.type === 'FT-3' ||
      etsFn?.type === 'FT-9' ||
      (COVER_WORD_RE.test(contextText) && (m.dpt === '5.001' || m.dpt === '5.003')),
  );
  if (hasCoverMove) {
    const cap = buildCoverCapability(deviceName, contextText, members, used);
    if (cap) caps.push(cap);
  }

  // 2. Climate: has HVAC mode (20.102/20.105) or a setpoint (9.001 named setpoint or multiple 9.001s
  //    or ETS heating function FT-4/FT-5/FT-6 with 9.001).
  const tempMembers = members.filter((m) => !used.has(m.ga.address) && m.dpt === '9.001');
  const hvacModeMembers = members.filter(
    (m) => !used.has(m.ga.address) && (m.dpt === '20.102' || m.dpt === '20.105'),
  );
  const hasSetpoint = tempMembers.some(
    (m) => SETPOINT_WORD_RE.test(m.ga.name) || (m.role && /setpoint/i.test(m.role)),
  );
  if (hvacModeMembers.length > 0 || hasSetpoint) {
    const cap = buildClimateCapability(deviceName, tempMembers, hvacModeMembers, used);
    if (cap) caps.push(cap);
  }

  // 3. Light or Switch: 1.001, 5.001, 3.007, 7.600, 232.600 (not already consumed by cover).
  const lightSwitchCandidates = members.filter(
    (m) =>
      !used.has(m.ga.address) &&
      (m.dpt === '1.001' ||
        m.dpt === '1' ||
        m.dpt === '5.001' ||
        m.dpt === '3.007' ||
        m.dpt === '7.600' ||
        m.dpt === '232.600'),
  );
  if (lightSwitchCandidates.length > 0) {
    const hasLightDpt = lightSwitchCandidates.some(
      (m) => m.dpt === '5.001' || m.dpt === '3.007' || m.dpt === '7.600' || m.dpt === '232.600',
    );
    const isEtsLightFn =
      etsFn?.type === 'FT-1' || etsFn?.type === 'FT-2' || etsFn?.type === 'FT-7' || etsFn?.type === 'FT-8';
    const isLight = hasLightDpt || isEtsLightFn || LIGHT_WORD_RE.test(contextText);
    const cap = isLight
      ? buildLightCapability(deviceName, lightSwitchCandidates, used)
      : buildSwitchCapability(deviceName, contextText, lightSwitchCandidates, used);
    if (cap) caps.push(cap);
  }

  // 4. Remaining standalone readings, contacts, buttons, and scenes on the same device.
  for (const m of members) {
    if (used.has(m.ga.address)) continue;
    const cap = buildStandaloneCapability(m, deviceName);
    if (cap) {
      used.add(m.ga.address);
      caps.push(cap);
    }
  }

  return caps;
}

function buildCoverCapability(
  deviceName: string,
  contextText: string,
  members: readonly GaWithRole[],
  used: Set<string>,
): KnxCapabilityConfig | null {
  const addresses: KnxCapabilityAddresses = {};
  for (const m of members) {
    const looksLikeStop =
      m.dpt === '1.010' ||
      m.dpt === '1.007' ||
      m.dpt === '3.008' ||
      ((m.dpt === '1.001' || m.dpt === '1' || m.dpt === '1.008' || m.dpt === '1.009') &&
        (STOP_WORD_RE.test(m.ga.name) || (m.role !== null && /stop/i.test(m.role))));
    if (looksLikeStop) {
      if (!addresses.stopGa) {
        addresses.stopGa = { ga: m.ga.address, dpt: m.dpt };
        used.add(m.ga.address);
      }
    } else if (m.dpt === '1.008' || m.dpt === '1.009') {
      if (!addresses.moveGa) {
        addresses.moveGa = { ga: m.ga.address, dpt: m.dpt };
        used.add(m.ga.address);
      }
    } else if (m.dpt === '5.001' || m.dpt === '5.003') {
      const isTilt =
        TILT_WORD_RE.test(m.ga.name) || m.dpt === '5.003' || (m.role && /slat|tilt/i.test(m.role));
      if (isTilt) {
        if (m.isStatus && !addresses.tiltStatusGa) {
          addresses.tiltStatusGa = { ga: m.ga.address, dpt: m.dpt };
        } else if (!addresses.tiltGa) {
          addresses.tiltGa = { ga: m.ga.address, dpt: m.dpt };
        } else if (!addresses.tiltStatusGa) {
          addresses.tiltStatusGa = { ga: m.ga.address, dpt: m.dpt };
        }
        used.add(m.ga.address);
      } else {
        if (m.isStatus && !addresses.positionStatusGa) {
          addresses.positionStatusGa = { ga: m.ga.address, dpt: m.dpt };
        } else if (!addresses.positionGa) {
          addresses.positionGa = { ga: m.ga.address, dpt: m.dpt };
        } else if (!addresses.positionStatusGa) {
          addresses.positionStatusGa = { ga: m.ga.address, dpt: m.dpt };
        }
        used.add(m.ga.address);
      }
    }
  }

  const primaryGa =
    addresses.moveGa?.ga ??
    addresses.positionGa?.ga ??
    addresses.positionStatusGa?.ga ??
    addresses.stopGa?.ga;
  if (!primaryGa) return null;

  return {
    key: `cover:${primaryGa}`,
    kind: 'cover',
    name: deviceName.slice(0, 120),
    readOnly: !addresses.moveGa && !addresses.positionGa && !addresses.stopGa && !addresses.tiltGa,
    deviceClass: inferCoverDeviceClass(contextText),
    unit: null,
    matter: true,
    addresses,
  };
}

function buildClimateCapability(
  deviceName: string,
  tempMembers: readonly GaWithRole[],
  modeMembers: readonly GaWithRole[],
  used: Set<string>,
): KnxCapabilityConfig | null {
  const addresses: KnxCapabilityAddresses = {};

  for (const m of tempMembers) {
    const isSp = SETPOINT_WORD_RE.test(m.ga.name) || (m.role !== null && /setpoint/i.test(m.role));
    if (isSp) {
      if (m.isStatus && !addresses.setpointStatusGa) {
        addresses.setpointStatusGa = { ga: m.ga.address, dpt: m.dpt };
      } else if (!addresses.setpointGa) {
        addresses.setpointGa = { ga: m.ga.address, dpt: m.dpt };
      } else if (!addresses.setpointStatusGa) {
        addresses.setpointStatusGa = { ga: m.ga.address, dpt: m.dpt };
      }
      used.add(m.ga.address);
    } else if (!addresses.temperatureGa) {
      addresses.temperatureGa = { ga: m.ga.address, dpt: m.dpt };
      used.add(m.ga.address);
    }
  }

  let modeDpt: string | null = null;
  for (const m of modeMembers) {
    modeDpt ??= m.dpt;
    if (m.isStatus && !addresses.modeStatusGa) {
      addresses.modeStatusGa = { ga: m.ga.address, dpt: m.dpt };
    } else if (!addresses.modeGa) {
      addresses.modeGa = { ga: m.ga.address, dpt: m.dpt };
    } else if (!addresses.modeStatusGa) {
      addresses.modeStatusGa = { ga: m.ga.address, dpt: m.dpt };
    }
    used.add(m.ga.address);
  }

  const primaryGa =
    addresses.setpointGa?.ga ??
    addresses.modeGa?.ga ??
    addresses.temperatureGa?.ga ??
    addresses.setpointStatusGa?.ga;
  if (!primaryGa) return null;

  const hvacModes =
    modeDpt === '20.105'
      ? ['auto', 'heat', 'cool', 'off', 'fan_only', 'dry']
      : modeDpt === '20.102'
        ? ['auto', 'comfort', 'standby', 'eco', 'frost_protection']
        : undefined;

  return {
    key: `climate:${primaryGa}`,
    kind: 'climate',
    name: deviceName.slice(0, 120),
    readOnly: !addresses.setpointGa && !addresses.modeGa,
    deviceClass: null,
    unit: '°C',
    matter: true,
    min: 5,
    max: 35,
    step: 0.5,
    ...(hvacModes ? { hvacModes } : {}),
    addresses,
  };
}

function buildLightCapability(
  deviceName: string,
  candidates: readonly GaWithRole[],
  used: Set<string>,
): KnxCapabilityConfig | null {
  const addresses: KnxCapabilityAddresses = {};
  for (const m of candidates) {
    if (m.dpt === '1.001' || m.dpt === '1') {
      if (m.isStatus && !addresses.switchStatusGa) {
        addresses.switchStatusGa = { ga: m.ga.address, dpt: '1.001' };
      } else if (!addresses.switchGa) {
        addresses.switchGa = { ga: m.ga.address, dpt: '1.001' };
      } else if (!addresses.switchStatusGa) {
        addresses.switchStatusGa = { ga: m.ga.address, dpt: '1.001' };
      }
      used.add(m.ga.address);
    } else if (m.dpt === '5.001') {
      if (m.isStatus && !addresses.brightnessStatusGa) {
        addresses.brightnessStatusGa = { ga: m.ga.address, dpt: '5.001' };
      } else if (!addresses.brightnessGa) {
        addresses.brightnessGa = { ga: m.ga.address, dpt: '5.001' };
      } else if (!addresses.brightnessStatusGa) {
        addresses.brightnessStatusGa = { ga: m.ga.address, dpt: '5.001' };
      }
      used.add(m.ga.address);
    } else if (m.dpt === '3.007') {
      if (!addresses.dimmingGa) {
        addresses.dimmingGa = { ga: m.ga.address, dpt: '3.007' };
        used.add(m.ga.address);
      }
    } else if (m.dpt === '7.600') {
      if (m.isStatus && !addresses.colorTempStatusGa) {
        addresses.colorTempStatusGa = { ga: m.ga.address, dpt: '7.600' };
      } else if (!addresses.colorTempGa) {
        addresses.colorTempGa = { ga: m.ga.address, dpt: '7.600' };
      } else if (!addresses.colorTempStatusGa) {
        addresses.colorTempStatusGa = { ga: m.ga.address, dpt: '7.600' };
      }
      used.add(m.ga.address);
    } else if (m.dpt === '232.600') {
      if (m.isStatus && !addresses.rgbStatusGa) {
        addresses.rgbStatusGa = { ga: m.ga.address, dpt: '232.600' };
      } else if (!addresses.rgbGa) {
        addresses.rgbGa = { ga: m.ga.address, dpt: '232.600' };
      } else if (!addresses.rgbStatusGa) {
        addresses.rgbStatusGa = { ga: m.ga.address, dpt: '232.600' };
      }
      used.add(m.ga.address);
    }
  }

  const primaryGa =
    addresses.switchGa?.ga ??
    addresses.brightnessGa?.ga ??
    addresses.dimmingGa?.ga ??
    addresses.switchStatusGa?.ga ??
    addresses.brightnessStatusGa?.ga;
  if (!primaryGa) return null;

  return {
    key: `light:${primaryGa}`,
    kind: 'light',
    name: deviceName.slice(0, 120),
    readOnly:
      !addresses.switchGa &&
      !addresses.brightnessGa &&
      !addresses.dimmingGa &&
      !addresses.colorTempGa &&
      !addresses.rgbGa,
    deviceClass: null,
    unit: null,
    matter: true,
    addresses,
  };
}

function buildSwitchCapability(
  deviceName: string,
  contextText: string,
  candidates: readonly GaWithRole[],
  used: Set<string>,
): KnxCapabilityConfig | null {
  const addresses: KnxCapabilityAddresses = {};
  for (const m of candidates) {
    if (m.dpt !== '1.001' && m.dpt !== '1') continue;
    if (m.isStatus && !addresses.switchStatusGa) {
      addresses.switchStatusGa = { ga: m.ga.address, dpt: '1.001' };
    } else if (!addresses.switchGa) {
      addresses.switchGa = { ga: m.ga.address, dpt: '1.001' };
    } else if (!addresses.switchStatusGa) {
      addresses.switchStatusGa = { ga: m.ga.address, dpt: '1.001' };
    }
    used.add(m.ga.address);
  }

  const primaryGa = addresses.switchGa?.ga ?? addresses.switchStatusGa?.ga;
  if (!primaryGa) return null;

  // Report outlet class when clear; leave generic switches unclassified so the server decides everyday vs door.
  const deviceClass = OUTLET_WORD_RE.test(contextText) ? 'outlet' : null;
  return {
    key: `switch:${primaryGa}`,
    kind: 'switch',
    name: deviceName.slice(0, 120),
    readOnly: !addresses.switchGa,
    deviceClass,
    unit: null,
    matter: true,
    addresses,
  };
}

function buildStandaloneCapability(m: GaWithRole, deviceName: string): KnxCapabilityConfig | null {
  const { dpt, ga } = m;
  const label = (ga.name || deviceName).slice(0, 120);
  const fullText = `${deviceName} ${ga.name} ${ga.groupPath.join(' ')}`;

  if (dpt === '9.001' || dpt === '14.068') {
    return {
      key: `sensor:${ga.address}`,
      kind: 'sensor',
      name: label,
      readOnly: true,
      deviceClass: 'temperature',
      unit: '°C',
      matter: true,
      addresses: { valueGa: { ga: ga.address, dpt } },
    };
  }
  if (dpt === '9.004') {
    return {
      key: `sensor:${ga.address}`,
      kind: 'sensor',
      name: label,
      readOnly: true,
      deviceClass: 'illuminance',
      unit: 'lx',
      matter: true,
      addresses: { valueGa: { ga: ga.address, dpt } },
    };
  }
  if (dpt === '9.007') {
    return {
      key: `sensor:${ga.address}`,
      kind: 'sensor',
      name: label,
      readOnly: true,
      deviceClass: 'humidity',
      unit: '%',
      matter: true,
      addresses: { valueGa: { ga: ga.address, dpt } },
    };
  }
  if (dpt === '9.008') {
    return {
      key: `sensor:${ga.address}`,
      kind: 'sensor',
      name: label,
      readOnly: true,
      deviceClass: 'co2',
      unit: 'ppm',
      matter: true,
      addresses: { valueGa: { ga: ga.address, dpt } },
    };
  }
  if (dpt === '9.006') {
    return {
      key: `sensor:${ga.address}`,
      kind: 'sensor',
      name: label,
      readOnly: true,
      deviceClass: 'pressure',
      unit: 'Pa',
      matter: false,
      addresses: { valueGa: { ga: ga.address, dpt } },
    };
  }
  if (dpt === '9.005' || dpt === '9.028') {
    return {
      key: `sensor:${ga.address}`,
      kind: 'sensor',
      name: label,
      readOnly: true,
      deviceClass: 'wind_speed',
      unit: dpt === '9.028' ? 'km/h' : 'm/s',
      matter: false,
      addresses: { valueGa: { ga: ga.address, dpt } },
    };
  }
  if (dpt === '14.056' || dpt === '9.024') {
    return {
      key: `energy:${ga.address}`,
      kind: 'energy',
      name: label,
      readOnly: true,
      deviceClass: 'power',
      unit: dpt === '9.024' ? 'kW' : 'W',
      matter: true,
      addresses: { valueGa: { ga: ga.address, dpt } },
    };
  }
  if (dpt === '13.010' || dpt === '13.013') {
    return {
      key: `energy:${ga.address}`,
      kind: 'energy',
      name: label,
      readOnly: true,
      deviceClass: 'energy',
      unit: dpt === '13.010' ? 'Wh' : 'kWh',
      matter: true,
      addresses: { valueGa: { ga: ga.address, dpt } },
    };
  }
  if (dpt === '14.027' || dpt === '9.020') {
    return {
      key: `sensor:${ga.address}`,
      kind: 'sensor',
      name: label,
      readOnly: true,
      deviceClass: 'voltage',
      unit: dpt === '9.020' ? 'mV' : 'V',
      matter: false,
      addresses: { valueGa: { ga: ga.address, dpt } },
    };
  }
  if (dpt === '14.019' || dpt === '9.021') {
    return {
      key: `sensor:${ga.address}`,
      kind: 'sensor',
      name: label,
      readOnly: true,
      deviceClass: 'current',
      unit: dpt === '9.021' ? 'mA' : 'A',
      matter: false,
      addresses: { valueGa: { ga: ga.address, dpt } },
    };
  }
  if (dpt === '14.033') {
    return {
      key: `sensor:${ga.address}`,
      kind: 'sensor',
      name: label,
      readOnly: true,
      deviceClass: 'frequency',
      unit: 'Hz',
      matter: false,
      addresses: { valueGa: { ga: ga.address, dpt } },
    };
  }
  if (dpt === '1.017') {
    return {
      key: `button:${ga.address}`,
      kind: 'button',
      name: label,
      readOnly: false,
      deviceClass: null,
      unit: null,
      matter: true,
      addresses: { valueGa: { ga: ga.address, dpt } },
    };
  }
  if (dpt === '17.001' || dpt === '18.001') {
    return {
      key: `scene:${ga.address}`,
      kind: 'scene',
      name: label,
      readOnly: false,
      deviceClass: null,
      unit: null,
      matter: true,
      addresses: { valueGa: { ga: ga.address, dpt }, sceneNumber: 0 },
    };
  }
  if (dptMainType(dpt) === 1) {
    const info = inferBinaryDeviceClass(dpt, fullText);
    return {
      key: `binary:${ga.address}`,
      kind: 'binary',
      name: label,
      readOnly: true,
      deviceClass: info.deviceClass,
      unit: null,
      matter: true,
      isContact: info.isContact,
      addresses: { valueGa: { ga: ga.address, dpt } },
    };
  }

  // Generic numeric sensor for any other supported numeric DPT (5.004, 5.010, 7.xxx, 12.xxx, 13.xxx, 14.xxx).
  const main = dptMainType(dpt);
  if (main === 5 || main === 7 || main === 9 || main === 12 || main === 13 || main === 14) {
    return {
      key: `sensor:${ga.address}`,
      kind: 'sensor',
      name: label,
      readOnly: true,
      deviceClass: null,
      unit: dpt === '5.004' ? '%' : null,
      matter: false,
      addresses: { valueGa: { ga: ga.address, dpt } },
    };
  }

  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// Convert KnxDeviceConfig -> NativeDevice[] & readable status GAs
// ---------------------------------------------------------------------------------------------------------------

export function toNativeDevices(devices: readonly KnxDeviceConfig[]): NativeDevice[] {
  return devices.map((dev) => ({
    key: dev.key,
    name: dev.name,
    manufacturer: 'KNX',
    model: null,
    suggestedRoom: dev.suggestedRoom,
    capabilities: dev.capabilities.map(toNativeCapability),
  }));
}

function toNativeCapability(cap: KnxCapabilityConfig): NativeCapability {
  const meta: Partial<HouseCapabilityMeta> = {
    deviceClass: cap.deviceClass,
    unit: cap.unit,
    matter: cap.matter,
  };
  if (cap.min !== undefined) meta.min = cap.min;
  if (cap.max !== undefined) meta.max = cap.max;
  if (cap.step !== undefined) meta.step = cap.step;
  if (cap.isContact) meta.isContact = true;

  if (cap.kind === 'light') {
    meta.supportsBrightness = Boolean(cap.addresses.brightnessGa || cap.addresses.dimmingGa);
    meta.supportsColorTemp = Boolean(cap.addresses.colorTempGa);
    meta.supportsColor = Boolean(cap.addresses.rgbGa);
    if (meta.supportsColorTemp) {
      meta.minColorTempK = 2000;
      meta.maxColorTempK = 6500;
    }
  } else if (cap.kind === 'cover') {
    meta.supportsPosition = Boolean(cap.addresses.positionGa || cap.addresses.positionStatusGa);
    meta.supportsTilt = Boolean(cap.addresses.tiltGa || cap.addresses.tiltStatusGa);
    meta.supportsStop = Boolean(cap.addresses.stopGa);
  } else if (cap.kind === 'climate' && cap.hvacModes) {
    meta.hvacModes = [...cap.hvacModes];
  }

  return {
    key: cap.key,
    kind: cap.kind,
    name: cap.name,
    readOnly: cap.readOnly,
    meta,
  };
}

/**
 * Returns the deduplicated list of status/sensor group addresses that should be queried via
 * GroupValue_Read at startup to fill unknown states. Prefers dedicated status addresses.
 */
export function readableAddressesOf(devices: readonly KnxDeviceConfig[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (ref: KnxAddressRef | undefined) => {
    if (ref && !seen.has(ref.ga)) {
      seen.add(ref.ga);
      out.push(ref.ga);
    }
  };

  for (const dev of devices) {
    for (const cap of dev.capabilities) {
      const a = cap.addresses;
      if (cap.kind === 'light') {
        add(a.switchStatusGa ?? a.switchGa);
        add(a.brightnessStatusGa ?? a.brightnessGa);
        add(a.colorTempStatusGa ?? a.colorTempGa);
        add(a.rgbStatusGa ?? a.rgbGa);
      } else if (cap.kind === 'switch') {
        add(a.switchStatusGa ?? a.switchGa);
      } else if (cap.kind === 'cover') {
        add(a.positionStatusGa ?? a.positionGa);
        add(a.tiltStatusGa ?? a.tiltGa);
      } else if (cap.kind === 'climate') {
        add(a.temperatureGa);
        add(a.setpointStatusGa ?? a.setpointGa);
        add(a.modeStatusGa ?? a.modeGa);
      } else if (cap.kind === 'sensor' || cap.kind === 'binary' || cap.kind === 'energy') {
        add(a.valueGa);
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Incoming telegram -> HouseCapabilityState
// ---------------------------------------------------------------------------------------------------------------

export interface AppliedTelegram {
  state: HouseCapabilityState;
  pressed?: boolean;
}

/**
 * Applies an incoming KNX group telegram (GroupValue_Write or GroupValue_Response) to one capability's
 * current state. Returns null when the telegram does not apply to this capability or fails to decode.
 */
export function applyTelegramToCapability(
  cap: KnxCapabilityConfig,
  prev: HouseCapabilityState | null,
  telegram: KnxCemiTelegram,
  timestampIso: string,
): AppliedTelegram | null {
  if (telegram.apci !== ApciType.GROUP_VALUE_WRITE && telegram.apci !== ApciType.GROUP_VALUE_RESPONSE) {
    return null;
  }
  const ga = telegram.destinationAddress;
  const a = cap.addresses;
  const base: HouseCapabilityState = prev
    ? { ...prev, available: true, stale: false, lastChanged: timestampIso }
    : { available: true, stale: false, lastChanged: timestampIso };

  if (cap.kind === 'light') {
    const swRef = a.switchStatusGa ?? a.switchGa;
    if (swRef && swRef.ga === ga) {
      const val = decodeDpt(swRef.dpt, telegram.shortData, telegram.payload);
      if (typeof val !== 'boolean') return null;
      return { state: { ...base, on: val } };
    }
    const brRef = a.brightnessStatusGa ?? a.brightnessGa;
    if (brRef && brRef.ga === ga) {
      const val = decodeDpt(brRef.dpt, telegram.shortData, telegram.payload);
      if (typeof val !== 'number') return null;
      const pct = Math.min(100, Math.max(0, Math.round(val)));
      const on = a.switchStatusGa ? base.on : pct > 0;
      return { state: { ...base, brightness: pct, ...(on !== undefined ? { on } : {}) } };
    }
    const ctRef = a.colorTempStatusGa ?? a.colorTempGa;
    if (ctRef && ctRef.ga === ga) {
      const val = decodeDpt(ctRef.dpt, telegram.shortData, telegram.payload);
      if (typeof val !== 'number' || val <= 0) return null;
      return { state: { ...base, colorTempK: Math.round(val) } };
    }
    const rgbRef = a.rgbStatusGa ?? a.rgbGa;
    if (rgbRef && rgbRef.ga === ga) {
      const val = decodeDpt(rgbRef.dpt, telegram.shortData, telegram.payload);
      if (!Array.isArray(val)) return null;
      return { state: { ...base, rgb: val as HouseRgb } };
    }
    return null;
  }

  if (cap.kind === 'switch') {
    const swRef = a.switchStatusGa ?? a.switchGa;
    if (swRef && swRef.ga === ga) {
      const val = decodeDpt(swRef.dpt, telegram.shortData, telegram.payload);
      if (typeof val !== 'boolean') return null;
      return { state: { ...base, on: val } };
    }
    return null;
  }

  if (cap.kind === 'cover') {
    const posRef = a.positionStatusGa ?? a.positionGa;
    if (posRef && posRef.ga === ga) {
      const val = decodeDpt(posRef.dpt, telegram.shortData, telegram.payload);
      if (typeof val !== 'number') return null;
      // KNX DPT 5.001: 0% = fully up/open, 100% = fully down/closed. Whombat: 100 = open, 0 = closed.
      const whombatPos = Math.min(100, Math.max(0, Math.round(100 - val)));
      const coverState: HouseCoverState = whombatPos === 0 ? 'closed' : 'open';
      return { state: { ...base, position: whombatPos, coverState } };
    }
    const tiltRef = a.tiltStatusGa ?? a.tiltGa;
    if (tiltRef && tiltRef.ga === ga) {
      const val = decodeDpt(tiltRef.dpt, telegram.shortData, telegram.payload);
      if (typeof val !== 'number') return null;
      const whombatTilt =
        tiltRef.dpt === '5.003'
          ? Math.min(100, Math.max(0, Math.round(100 - (val / 360) * 100)))
          : Math.min(100, Math.max(0, Math.round(100 - val)));
      return { state: { ...base, tilt: whombatTilt } };
    }
    if (!posRef && a.moveGa && a.moveGa.ga === ga) {
      const val = decodeDpt(a.moveGa.dpt, telegram.shortData, telegram.payload);
      if (typeof val !== 'boolean') return null;
      return { state: { ...base, coverState: val ? 'closing' : 'opening' } };
    }
    if (!posRef && a.stopGa && a.stopGa.ga === ga) {
      return { state: { ...base, coverState: 'stopped' } };
    }
    return null;
  }

  if (cap.kind === 'climate') {
    if (a.temperatureGa && a.temperatureGa.ga === ga) {
      const val = decodeDpt(a.temperatureGa.dpt, telegram.shortData, telegram.payload);
      if (typeof val !== 'number') return null;
      return { state: { ...base, temperature: val, unit: '°C' } };
    }
    const spRef = a.setpointStatusGa ?? a.setpointGa;
    if (spRef && spRef.ga === ga) {
      const val = decodeDpt(spRef.dpt, telegram.shortData, telegram.payload);
      if (typeof val !== 'number') return null;
      return { state: { ...base, targetTemp: val, unit: '°C' } };
    }
    const modeRef = a.modeStatusGa ?? a.modeGa;
    if (modeRef && modeRef.ga === ga) {
      const val = decodeDpt(modeRef.dpt, telegram.shortData, telegram.payload);
      if (typeof val !== 'string') return null;
      const on = val !== 'off' && val !== 'frost_protection';
      return { state: { ...base, hvacMode: val, on } };
    }
    return null;
  }

  if (cap.kind === 'sensor' && a.valueGa && a.valueGa.ga === ga) {
    const val = decodeDpt(a.valueGa.dpt, telegram.shortData, telegram.payload);
    if (typeof val !== 'number') return null;
    return {
      state: {
        ...base,
        value: val,
        ...(cap.unit ? { unit: cap.unit } : {}),
        ...(cap.deviceClass === 'temperature' ? { temperature: val } : {}),
      },
    };
  }

  if (cap.kind === 'binary' && a.valueGa && a.valueGa.ga === ga) {
    const val = decodeDpt(a.valueGa.dpt, telegram.shortData, telegram.payload);
    if (typeof val !== 'boolean') return null;
    return {
      state: {
        ...base,
        on: val,
        value: val,
        ...(cap.isContact ? { contactOpen: val } : {}),
      },
    };
  }

  if (cap.kind === 'energy' && a.valueGa && a.valueGa.ga === ga) {
    const val = decodeDpt(a.valueGa.dpt, telegram.shortData, telegram.payload);
    if (typeof val !== 'number') return null;
    if (cap.deviceClass === 'power') {
      const watts = cap.unit === 'kW' ? Math.round(val * 1000) : Math.round(val);
      const direction = watts > 15 ? 'import' : watts < -15 ? 'export' : 'idle';
      return {
        state: {
          ...base,
          value: val,
          unit: cap.unit ?? 'W',
          powerW: watts,
          direction,
        },
      };
    }
    const kwh = cap.unit === 'Wh' ? Math.round((val / 1000) * 1000) / 1000 : val;
    return {
      state: {
        ...base,
        value: val,
        unit: cap.unit ?? 'kWh',
        energyKwh: kwh,
      },
    };
  }

  if (cap.kind === 'button' && a.valueGa && a.valueGa.ga === ga) {
    const val = decodeDpt(a.valueGa.dpt, telegram.shortData, telegram.payload);
    if (val !== true) return null;
    return { state: { ...base, lastPressedAt: timestampIso }, pressed: true };
  }

  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// HouseActionCommand -> planned KNX writes
// ---------------------------------------------------------------------------------------------------------------

export interface KnxPlannedWrite {
  ga: string;
  shortData: number;
  payload: Uint8Array;
}

export type KnxActionPlan =
  | { ok: true; writes: KnxPlannedWrite[]; isDoor: boolean }
  | { ok: false; errorCode: HouseActionErrorCode };

function encodeWrite(ref: KnxAddressRef, value: unknown): KnxPlannedWrite {
  const enc = encodeDpt(ref.dpt, value);
  return { ga: ref.ga, shortData: enc.shortData, payload: enc.payload };
}

const DOOR_COVER_CLASSES = new Set(['door', 'gate', 'garage']);

export function planKnxAction(
  cap: KnxCapabilityConfig,
  currentState: HouseCapabilityState | null,
  action: HouseActionCommand,
): KnxActionPlan {
  if (cap.readOnly) return { ok: false, errorCode: 'read_only' };
  const a = cap.addresses;
  const isDoor =
    action.kind === 'door' ||
    (cap.kind === 'cover' && cap.deviceClass !== null && DOOR_COVER_CLASSES.has(cap.deviceClass));

  if (cap.kind === 'light') {
    if (action.kind === 'turn_on') {
      const writes: KnxPlannedWrite[] = [];
      if (action.brightness !== undefined) {
        if (action.brightness === 0) {
          if (a.switchGa) writes.push(encodeWrite(a.switchGa, false));
          else if (a.brightnessGa) writes.push(encodeWrite(a.brightnessGa, 0));
          else return { ok: false, errorCode: 'unsupported' };
          return { ok: true, writes, isDoor: false };
        }
        if (a.brightnessGa) writes.push(encodeWrite(a.brightnessGa, action.brightness));
        else if (a.switchGa) writes.push(encodeWrite(a.switchGa, true));
        else return { ok: false, errorCode: 'unsupported' };
      }
      if (action.colorTempK !== undefined) {
        if (!a.colorTempGa) return { ok: false, errorCode: 'unsupported' };
        writes.push(encodeWrite(a.colorTempGa, action.colorTempK));
      }
      if (action.rgb !== undefined) {
        if (!a.rgbGa) return { ok: false, errorCode: 'unsupported' };
        writes.push(encodeWrite(a.rgbGa, action.rgb));
      }
      if (writes.length === 0) {
        if (a.switchGa) writes.push(encodeWrite(a.switchGa, true));
        else if (a.brightnessGa) writes.push(encodeWrite(a.brightnessGa, 100));
        else if (a.dimmingGa) writes.push(encodeWrite(a.dimmingGa, { control: 1, stepCode: 1 }));
        else return { ok: false, errorCode: 'unsupported' };
      }
      return { ok: true, writes, isDoor: false };
    }
    if (action.kind === 'turn_off') {
      if (a.switchGa) return { ok: true, writes: [encodeWrite(a.switchGa, false)], isDoor: false };
      if (a.brightnessGa) return { ok: true, writes: [encodeWrite(a.brightnessGa, 0)], isDoor: false };
      if (a.dimmingGa) {
        return { ok: true, writes: [encodeWrite(a.dimmingGa, { control: 0, stepCode: 1 })], isDoor: false };
      }
      return { ok: false, errorCode: 'unsupported' };
    }
    if (action.kind === 'toggle') {
      if (typeof currentState?.on !== 'boolean') return { ok: false, errorCode: 'unknown_state' };
      const target = !currentState.on;
      if (a.switchGa) return { ok: true, writes: [encodeWrite(a.switchGa, target)], isDoor: false };
      if (a.brightnessGa) {
        return { ok: true, writes: [encodeWrite(a.brightnessGa, target ? 100 : 0)], isDoor: false };
      }
      return { ok: false, errorCode: 'unsupported' };
    }
    if (action.kind === 'set_brightness') {
      if (action.brightness < 0 || action.brightness > 100) return { ok: false, errorCode: 'out_of_range' };
      if (a.brightnessGa) {
        return { ok: true, writes: [encodeWrite(a.brightnessGa, action.brightness)], isDoor: false };
      }
      if (a.dimmingGa) {
        if (action.brightness === 0 && a.switchGa) {
          return { ok: true, writes: [encodeWrite(a.switchGa, false)], isDoor: false };
        }
        const cur = currentState?.brightness ?? (currentState?.on ? 50 : 0);
        const diff = action.brightness - cur;
        const control: 0 | 1 = diff >= 0 ? 1 : 0;
        const abs = Math.abs(diff);
        const stepCode = abs >= 50 ? 1 : abs >= 25 ? 2 : abs >= 12 ? 3 : abs >= 6 ? 4 : abs > 0 ? 5 : 0;
        return { ok: true, writes: [encodeWrite(a.dimmingGa, { control, stepCode })], isDoor: false };
      }
      return { ok: false, errorCode: 'unsupported' };
    }
    if (action.kind === 'set_color_temp') {
      if (!a.colorTempGa) return { ok: false, errorCode: 'unsupported' };
      if (action.colorTempK < 2000 || action.colorTempK > 6500) {
        return { ok: false, errorCode: 'out_of_range' };
      }
      return { ok: true, writes: [encodeWrite(a.colorTempGa, action.colorTempK)], isDoor: false };
    }
    if (action.kind === 'set_color') {
      if (!a.rgbGa) return { ok: false, errorCode: 'unsupported' };
      return { ok: true, writes: [encodeWrite(a.rgbGa, action.rgb)], isDoor: false };
    }
    return { ok: false, errorCode: 'unsupported' };
  }

  if (cap.kind === 'switch') {
    if (!a.switchGa) return { ok: false, errorCode: 'read_only' };
    if (action.kind === 'turn_on') {
      return { ok: true, writes: [encodeWrite(a.switchGa, true)], isDoor: false };
    }
    if (action.kind === 'turn_off') {
      return { ok: true, writes: [encodeWrite(a.switchGa, false)], isDoor: false };
    }
    if (action.kind === 'toggle') {
      if (typeof currentState?.on !== 'boolean') return { ok: false, errorCode: 'unknown_state' };
      return { ok: true, writes: [encodeWrite(a.switchGa, !currentState.on)], isDoor: false };
    }
    if (action.kind === 'door' && action.command === 'open') {
      return { ok: true, writes: [encodeWrite(a.switchGa, true)], isDoor: true };
    }
    return { ok: false, errorCode: 'unsupported' };
  }

  if (cap.kind === 'cover') {
    const cmd =
      action.kind === 'door'
        ? action.command === 'open' || action.command === 'close' || action.command === 'stop'
          ? action.command
          : null
        : action.kind === 'set_cover'
          ? (action.command ?? null)
          : null;

    if (action.kind === 'door' && !cmd) return { ok: false, errorCode: 'unsupported' };

    if (cmd === 'open') {
      if (a.moveGa) return { ok: true, writes: [encodeWrite(a.moveGa, false)], isDoor };
      if (a.positionGa) return { ok: true, writes: [encodeWrite(a.positionGa, 0)], isDoor };
      return { ok: false, errorCode: 'unsupported' };
    }
    if (cmd === 'close') {
      if (a.moveGa) return { ok: true, writes: [encodeWrite(a.moveGa, true)], isDoor };
      if (a.positionGa) return { ok: true, writes: [encodeWrite(a.positionGa, 100)], isDoor };
      return { ok: false, errorCode: 'unsupported' };
    }
    if (cmd === 'stop') {
      if (!a.stopGa) return { ok: false, errorCode: 'unsupported' };
      if (a.stopGa.dpt === '3.008') {
        return { ok: true, writes: [encodeWrite(a.stopGa, { control: 0, stepCode: 0 })], isDoor };
      }
      // DPT 1.010: 0 = stop; DPT 1.007/1.001: 1 = step/stop pulse.
      const stopVal = a.stopGa.dpt !== '1.010';
      return { ok: true, writes: [encodeWrite(a.stopGa, stopVal)], isDoor };
    }
    if (action.kind === 'set_cover') {
      const writes: KnxPlannedWrite[] = [];
      if (action.position !== undefined) {
        if (!a.positionGa) return { ok: false, errorCode: 'unsupported' };
        if (action.position < 0 || action.position > 100) return { ok: false, errorCode: 'out_of_range' };
        writes.push(encodeWrite(a.positionGa, 100 - action.position));
      }
      if (action.tilt !== undefined) {
        if (!a.tiltGa) return { ok: false, errorCode: 'unsupported' };
        if (action.tilt < 0 || action.tilt > 100) return { ok: false, errorCode: 'out_of_range' };
        const tiltVal =
          a.tiltGa.dpt === '5.003' ? Math.round(((100 - action.tilt) / 100) * 360) : 100 - action.tilt;
        writes.push(encodeWrite(a.tiltGa, tiltVal));
      }
      if (writes.length > 0) return { ok: true, writes, isDoor };
    }
    return { ok: false, errorCode: 'unsupported' };
  }

  if (cap.kind === 'climate') {
    if (action.kind === 'set_temperature') {
      if (!a.setpointGa) return { ok: false, errorCode: 'unsupported' };
      if (
        (typeof cap.min === 'number' && action.temperature < cap.min) ||
        (typeof cap.max === 'number' && action.temperature > cap.max)
      ) {
        return { ok: false, errorCode: 'out_of_range' };
      }
      return { ok: true, writes: [encodeWrite(a.setpointGa, action.temperature)], isDoor: false };
    }
    if (action.kind === 'set_climate_mode') {
      if (!a.modeGa) return { ok: false, errorCode: 'unsupported' };
      try {
        return { ok: true, writes: [encodeWrite(a.modeGa, action.mode)], isDoor: false };
      } catch {
        return { ok: false, errorCode: 'unsupported' };
      }
    }
    return { ok: false, errorCode: 'unsupported' };
  }

  if (cap.kind === 'button') {
    if (!a.valueGa) return { ok: false, errorCode: 'unsupported' };
    if (action.kind === 'press' || (action.kind === 'door' && action.command === 'open')) {
      return { ok: true, writes: [encodeWrite(a.valueGa, true)], isDoor };
    }
    return { ok: false, errorCode: 'unsupported' };
  }

  if (cap.kind === 'scene') {
    if (!a.valueGa) return { ok: false, errorCode: 'unsupported' };
    if (action.kind === 'activate_scene') {
      const sceneNum = a.sceneNumber ?? 0;
      const val = a.valueGa.dpt === '18.001' ? { scene: sceneNum, learn: false } : sceneNum;
      return { ok: true, writes: [encodeWrite(a.valueGa, val)], isDoor: false };
    }
    return { ok: false, errorCode: 'unsupported' };
  }

  return { ok: false, errorCode: 'unsupported' };
}
